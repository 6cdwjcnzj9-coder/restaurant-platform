-- نفّذ هذا الملف مرة واحدة في Supabase: SQL Editor ← New query ← الصق ← Run
create table if not exists public.records (
  col text not null,
  id text not null,
  date text,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (col, id)
);
create index if not exists records_col_date on public.records (col, date);

alter table public.records enable row level security;

-- صلاحيات الوصول عبر Data API (ضرورية في المشاريع الجديدة)
grant usage on schema public to authenticated;
grant select, insert, update on public.records to authenticated;

drop policy if exists "signed-in users read" on public.records;
drop policy if exists "signed-in users write" on public.records;
drop policy if exists "signed-in users update" on public.records;
create policy "signed-in users read"   on public.records for select to authenticated using (true);
create policy "signed-in users write"  on public.records for insert to authenticated with check (true);
create policy "signed-in users update" on public.records for update to authenticated using (true) with check (true);
-- لا توجد سياسة حذف: لا تُحذف أي عملية مالية نهائياً.

alter table public.records replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.records;
exception when duplicate_object then null; end $$;
