-- NKST contributions record: database setup.
-- Paste all of this into Supabase > SQL Editor > New query, then press Run. Run it once.

create extension if not exists pgcrypto;

create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  grp text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists causes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  target numeric not null default 0,
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now()
);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id) on delete restrict,
  cause_id uuid not null references causes(id) on delete restrict,
  amount numeric not null check (amount > 0),
  date date not null default current_date,
  note text not null default '',
  void boolean not null default false,
  void_reason text not null default '',
  history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_member on payments(member_id);
create index if not exists payments_cause on payments(cause_id);

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  name text not null default 'NKST',
  cur text not null default '₦'
);
insert into settings (id) values (1) on conflict do nothing;

-- Who may change records. Add people here (see SETUP.md, step 4).
create table if not exists admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  added_at timestamptz not null default now()
);

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid());
$$;

alter table members  enable row level security;
alter table causes   enable row level security;
alter table payments enable row level security;
alter table settings enable row level security;
alter table admins   enable row level security;

-- Everyone, signed in or not, can read the records (the public audit side).
create policy "public read" on members  for select using (true);
create policy "public read" on causes   for select using (true);
create policy "public read" on payments for select using (true);
create policy "public read" on settings for select using (true);

-- Only admins can add or change.
create policy "admin insert" on members for insert to authenticated with check (is_admin());
create policy "admin update" on members for update to authenticated using (is_admin()) with check (is_admin());
create policy "admin delete" on members for delete to authenticated using (is_admin());
create policy "admin insert" on causes  for insert to authenticated with check (is_admin());
create policy "admin update" on causes  for update to authenticated using (is_admin()) with check (is_admin());
create policy "admin delete" on causes  for delete to authenticated using (is_admin());
create policy "admin insert" on payments for insert to authenticated with check (is_admin());
create policy "admin update" on payments for update to authenticated using (is_admin()) with check (is_admin());
-- No delete policy on payments: entries can be cancelled with a reason, never erased.
create policy "admin update" on settings for update to authenticated using (is_admin()) with check (is_admin());

-- Each signed-in person can only see whether they themselves are an admin.
create policy "see self" on admins for select to authenticated using (user_id = auth.uid());
