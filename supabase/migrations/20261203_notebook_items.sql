-- Cloud Mistake Book (错题本云端持久化 + COS 外网图片地址)
-- Run in Supabase SQL Editor (idempotent)

CREATE TABLE IF NOT EXISTS public.notebook_items (
  id                TEXT        NOT NULL,
  user_id           UUID        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  question_text     TEXT        NOT NULL,
  child_answer      TEXT        NOT NULL DEFAULT '',
  teacher_note      TEXT        NOT NULL DEFAULT '',
  subject           TEXT        NOT NULL DEFAULT 'unknown',
  source            TEXT        NOT NULL DEFAULT '',
  image_cos_url     TEXT        NULL,
  image_cos_path    TEXT        NULL,
  lesson            JSONB       NOT NULL DEFAULT '{}'::jsonb,
  attempts          JSONB       NOT NULL DEFAULT '[]'::jsonb,
  is_corrected      BOOLEAN     NOT NULL DEFAULT FALSE,
  mistake_count     INTEGER     NOT NULL DEFAULT 1,
  recorded_at_ms    BIGINT      NOT NULL,
  deleted_at        TIMESTAMPTZ NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_notebook_items_user_active
  ON public.notebook_items (user_id, recorded_at_ms DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_notebook_items_user_subject
  ON public.notebook_items (user_id, subject)
  WHERE deleted_at IS NULL;

ALTER TABLE public.notebook_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notebook_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.notebook_items TO service_role;

COMMENT ON TABLE public.notebook_items IS '错题本云端记录表：保存题目、解析、订正历史与 COS 公网访问地址';
COMMENT ON COLUMN public.notebook_items.image_cos_url IS '腾讯云 CloudBase COS 外网可访问地址 (download_url)';
COMMENT ON COLUMN public.notebook_items.image_cos_path IS '腾讯云 CloudBase COS 对象路径 (uploads/notebook/...)';
