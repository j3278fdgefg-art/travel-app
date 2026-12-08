-- ============================================
-- RLS 加固：非主辦人/非成員不能直接讀寫旅程資料
-- 在 Supabase Dashboard > SQL Editor 貼上執行一次即可（重複執行也安全）
--
-- 執行時 Supabase 會警告「destructive operations」：那是因為下面會先移除
-- 這幾張表「舊的存取規則」再建立新規則；只動規則，不會刪除或修改任何資料。
-- ============================================

-- 共用函式：目前登入的人是不是這個旅程的主辦人或已加入的成員
create or replace function is_trip_member(p_trip_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from trips where id = p_trip_id and owner_id = auth.uid()
  ) or exists (
    select 1 from trip_members where trip_id = p_trip_id and user_id = auth.uid()
  );
$$;

-- 共用函式：這個旅程目前是不是「有邀請連結生效中」（一次性連結未過期，或永久連結存在）
create or replace function has_active_invite(p_trip_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from trips
    where id = p_trip_id
      and (
        permanent_invite_token is not null
        or (single_use_token is not null and (invite_expires_at is null or invite_expires_at > now()))
      )
  );
$$;

-- 確保每張表都有開啟權限控管
alter table trips enable row level security;
alter table trip_members enable row level security;
alter table itinerary_days enable row level security;
alter table itinerary_items enable row level security;
alter table bookings enable row level security;
alter table expenses enable row level security;
alter table checklist_items enable row level security;
alter table favorites enable row level security;

-- 移除這幾張表「所有」舊規則（包含之前在後台另外加、名字不知道的開放規則），
-- 否則舊的開放規則會繼續放行，加固等於沒做
do $$
declare r record;
begin
  for r in
    select policyname, tablename from pg_policies
    where schemaname = 'public'
      and tablename in ('trips', 'trip_members', 'itinerary_days', 'itinerary_items',
                        'bookings', 'expenses', 'checklist_items', 'favorites')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- trips：主辦人/成員可讀、可改；只有主辦人能建立（owner_id 必須是自己）與刪除。
-- 建立時要直接比對 owner_id：新的一筆在寫入當下還查不到，用 is_trip_member 會被擋。
create policy "trips_select" on trips
  for select using (owner_id = auth.uid() or is_trip_member(id));
create policy "trips_insert" on trips
  for insert with check (owner_id = auth.uid());
create policy "trips_update" on trips
  for update using (owner_id = auth.uid() or is_trip_member(id))
  with check (owner_id = auth.uid() or is_trip_member(id));
create policy "trips_delete" on trips
  for delete using (owner_id = auth.uid());

-- 還沒加入的人：只有在「目前有邀請連結生效中」時，才能讀到旅程基本資料（給邀請確認畫面用）
create policy "trips_invite_preview" on trips
  for select using (has_active_invite(id));

-- trip_members：主辦人/成員可完整讀寫
create policy "trip_members_rw" on trip_members
  for all using (is_trip_member(trip_id))
  with check (is_trip_member(trip_id));

-- 邀請生效期間，登入的使用者可以「新增自己」來加入
create policy "trip_members_join_insert" on trip_members
  for insert with check (
    user_id = auth.uid() and has_active_invite(trip_id)
  );

-- 每個人都看得到「自己」的成員資料（確認自己是否已加入、加入/認領後讀回自己那筆）
create policy "trip_members_select_self" on trip_members
  for select using (user_id = auth.uid());

-- 邀請生效期間，已登入的人可以看到「還沒綁定帳號」的成員（用來找同名成員合併），
-- 並認領成自己；已經綁定帳號的其他成員資料一律看不到
create policy "trip_members_join_view_unlinked" on trip_members
  for select to authenticated using (
    user_id is null and has_active_invite(trip_id)
  );
create policy "trip_members_join_claim" on trip_members
  for update using (
    user_id is null and has_active_invite(trip_id)
  ) with check (
    user_id = auth.uid()
  );

-- 其他旅程相關資料表：只有主辦人/成員能讀寫
create policy "itinerary_days_member_rw" on itinerary_days
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

create policy "itinerary_items_member_rw" on itinerary_items
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

create policy "bookings_member_rw" on bookings
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

create policy "expenses_member_rw" on expenses
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

create policy "checklist_member_rw" on checklist_items
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

create policy "favorites_member_rw" on favorites
  for all using (is_trip_member(trip_id)) with check (is_trip_member(trip_id));

-- activity_logs（編輯紀錄）：沿用原本「只有主辦人能讀」的設計，不放寬，維持原本 policy 不動
