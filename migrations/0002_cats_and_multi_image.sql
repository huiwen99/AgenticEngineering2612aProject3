-- Cats become first-class so each cat can have its own page.
CREATE TABLE cats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL DEFAULT 'pet' CHECK (kind IN ('pet','stray')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, name)
);

-- A post (photos row) can now hold several images (carousel).
CREATE TABLE photo_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_photo_images_photo ON photo_images(photo_id, position);

ALTER TABLE photos ADD COLUMN cat_id INTEGER REFERENCES cats(id);

-- Carry existing data over.
INSERT INTO photo_images (photo_id, r2_key, content_type, position)
  SELECT id, r2_key, content_type, 0 FROM photos;

INSERT INTO cats (user_id, name, kind)
  SELECT user_id, COALESCE(NULLIF(cat_name, ''), 'Unnamed cat'), MIN(kind)
  FROM photos
  GROUP BY user_id, lower(COALESCE(NULLIF(cat_name, ''), 'Unnamed cat'));

UPDATE photos SET cat_id = (
  SELECT c.id FROM cats c
  WHERE c.user_id = photos.user_id AND c.name = COALESCE(NULLIF(photos.cat_name, ''), 'Unnamed cat')
);

CREATE INDEX idx_photos_cat ON photos(cat_id);
-- Note: photos.cat_name / photos.kind are legacy columns, no longer read.
-- photos.r2_key / content_type now just mirror the post's first (cover) image.
