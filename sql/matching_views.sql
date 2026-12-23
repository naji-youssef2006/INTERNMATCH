-- Vues SQL légères pour le tableau de bord de matching
CREATE OR REPLACE VIEW public.v_offer_match_summary AS
SELECT
  id,
  title,
  created_at
FROM public.offers;
