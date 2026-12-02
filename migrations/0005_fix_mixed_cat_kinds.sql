-- Corrective migration for 0002 (which is already published and must not change).
-- 0002 gave every cat kind = MIN(legacy photos.kind), so a cat whose old posts mixed 'pet' and
-- 'stray' became 'pet'. Recompute from the legacy photos.kind column: the most common kind among
-- the cat's legacy posts wins; on a tie the cat stays 'pet' (what 0002 chose).
--
-- Deliberately narrow, to avoid undoing later user edits:
--  * only cats whose legacy posts really are mixed (uniform cats already got the right kind; hence the EXISTS pet check);
--  * only cats currently 'pet' (the only value 0002 could give a mixed cat);
--  * legacy posts are identified by a non-empty photos.cat_name (posts uploaded after 0002 leave it '').
-- Not recoverable: the kind of individual posts (kind is per cat now), cats edited by hand after 0002,
-- and legacy posts that had no cat name (grouped as "Unnamed cat"; left untouched).
UPDATE cats SET kind = 'stray'
WHERE kind = 'pet'
  AND EXISTS (SELECT 1 FROM photos p WHERE p.cat_id = cats.id AND p.cat_name <> '' AND p.kind = 'pet')
  AND (SELECT COUNT(*) FROM photos p WHERE p.cat_id = cats.id AND p.cat_name <> '' AND p.kind = 'stray')
    > (SELECT COUNT(*) FROM photos p WHERE p.cat_id = cats.id AND p.cat_name <> '' AND p.kind = 'pet');

-- The upload route finds a new post by its (random, per-upload) R2 key: make that lookup indexed
-- and guarantee uniqueness. Keys are `<userId>/<uuid>`, so existing rows cannot collide.
CREATE UNIQUE INDEX idx_photos_r2_key ON photos(r2_key);
