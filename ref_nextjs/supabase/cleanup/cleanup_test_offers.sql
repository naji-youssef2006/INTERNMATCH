-- Nettoyage des offres de test (« PFE P13 1 », « PFE closed », « PFE java c9c3d186 », entreprises « P13 d5b16104 », « Test (5849b5) »...).
-- Volontairement hors de supabase/migrations : à exécuter à la main, étape par étape, dans le SQL Editor de Supabase.
-- Motifs (identiques au garde-fou du code, src/lib/offers/company-name.ts), insensibles à la casse :
--   titre   : ^PFE\s+P\d+  |  ^PFE\s+closed$  |  \s(?=[0-9a-f]*\d)[0-9a-f]{6,}$  (suffixe hexadécimal contenant un chiffre)
--   société : ^P\d+\s+[0-9a-f]{6,}$  |  ^test\s*\(  |  ^PFE\s+P\d+
-- Les vraies offres (ex. « DATA JUNIOR (pfe) » d'ADAPTIVE IT) ne correspondent à aucun motif.

-- ÉTAPE 1 : vérification (lecture seule). Contrôle la liste avant de continuer.
select o.id, o.title, o.status, c.name as company, c.claimed_by is not null as claimed,
       (select count(*) from applications a where a.offer_id = o.id) as applications
from pfe_offers o join companies c on c.id = o.company_id
where o.title ~* '^PFE\s+P\d+' or o.title ~* '^PFE\s+closed$' or o.title ~* '\s(?=[0-9a-f]*\d)[0-9a-f]{6,}$'
   or c.name ~* '^P\d+\s+[0-9a-f]{6,}$' or c.name ~* '^test\s*\(' or c.name ~* '^PFE\s+P\d+'
order by c.name, o.title;

-- Entreprises factices qui seraient supprimées (aucune autre offre, jamais revendiquées par un compte).
select c.id, c.name from companies c
where (c.name ~* '^P\d+\s+[0-9a-f]{6,}$' or c.name ~* '^test\s*\(' or c.name ~* '^PFE\s+P\d+') and c.claimed_by is null
  and not exists (select 1 from pfe_offers o where o.company_id = c.id
    and not (o.title ~* '^PFE\s+P\d+' or o.title ~* '^PFE\s+closed$' or o.title ~* '\s(?=[0-9a-f]*\d)[0-9a-f]{6,}$'));

-- ÉTAPE 2 : suppression (à lancer seulement après validation de l'étape 1).
-- Les règles, candidatures, scores et décisions liés partent par ON DELETE CASCADE.
begin;
delete from pfe_offers o using companies c
 where c.id = o.company_id
   and (o.title ~* '^PFE\s+P\d+' or o.title ~* '^PFE\s+closed$' or o.title ~* '\s(?=[0-9a-f]*\d)[0-9a-f]{6,}$'
        or c.name ~* '^P\d+\s+[0-9a-f]{6,}$' or c.name ~* '^test\s*\(' or c.name ~* '^PFE\s+P\d+');
delete from companies c
 where (c.name ~* '^P\d+\s+[0-9a-f]{6,}$' or c.name ~* '^test\s*\(' or c.name ~* '^PFE\s+P\d+') and c.claimed_by is null
   and not exists (select 1 from pfe_offers o where o.company_id = c.id);
commit;

-- ÉTAPE 3 : contrôle final (doit renvoyer 0 ligne).
select o.id, o.title from pfe_offers o join companies c on c.id = o.company_id
where o.title ~* '^PFE\s+P\d+' or o.title ~* '^PFE\s+closed$' or o.title ~* '\s(?=[0-9a-f]*\d)[0-9a-f]{6,}$'
   or c.name ~* '^P\d+\s+[0-9a-f]{6,}$' or c.name ~* '^test\s*\(';