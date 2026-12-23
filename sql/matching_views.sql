-- Vues, index et politiques RLS pour le tableau de bord de matching InternMatch
CREATE INDEX IF NOT EXISTS idx_offers_created_at
  ON public.offers (created_at DESC);

CREATE OR REPLACE VIEW public.v_offer_match_summary AS
SELECT
  id,
  title,
  created_at
FROM public.offers;

CREATE OR REPLACE FUNCTION public.refresh_match_metrics()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  PERFORM pg_notify('internmatch_metrics', 'refresh_requested');
END;
$$;

ALTER TABLE public.offers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'offers'
      AND policyname = 'offers_read_authenticated'
  ) THEN
    CREATE POLICY offers_read_authenticated
      ON public.offers
      FOR SELECT
      TO authenticated
      USING (true);
  END IF;
END
$$;
