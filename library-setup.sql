-- Additive Eldritch Archive library / evidence migration. Run once in SQL Editor.
begin;
alter table public.ea_members add column if not exists joined_at timestamptz;
alter table public.ea_members alter column joined_at set default now();
create or replace function public.ea_join(code uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare cid uuid;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select campaign_id into cid from public.ea_invites where token=code and expires_at>now() for share;
 if cid is null then raise exception 'Invitation expired or invalid'; end if;
 if not public.ea_is_keeper(cid) then insert into public.ea_members(campaign_id,user_id) values(cid,auth.uid()) on conflict do nothing; end if;
 return cid;
end;$$;

-- Only the actual campaign owner can obtain the roster. Historical dates stay unknown.
create or replace function public.ea_library_roster() returns table(campaign_id uuid,user_id uuid,email text,display_name text,joined_at timestamptz)
language sql stable security definer set search_path='' as $$
 select m.campaign_id,m.user_id,u.email::text,coalesce(nullif(u.raw_user_meta_data->>'display_name',''),nullif(u.raw_user_meta_data->>'full_name',''),''),m.joined_at
 from public.ea_members m join auth.users u on u.id=m.user_id
 where public.ea_is_keeper(m.campaign_id) order by m.campaign_id,m.joined_at nulls first,m.user_id
$$;
revoke all on function public.ea_library_roster() from public,anon,authenticated;
grant execute on function public.ea_library_roster() to authenticated;
-- Shared, player-safe banners. Kept out of the small campaign metadata payload.
create table if not exists public.ea_campaign_banners (
 id uuid primary key references public.ea_campaigns(id) on delete cascade,
 image text not null check(length(image)<=160000 and image ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$')
);
alter table public.ea_campaign_banners enable row level security;
revoke all on public.ea_campaign_banners from public,anon,authenticated;
grant select,insert,update,delete on public.ea_campaign_banners to authenticated;
drop policy if exists ea_banner_read on public.ea_campaign_banners;
create policy ea_banner_read on public.ea_campaign_banners for select to authenticated using(public.ea_is_member(id));
drop policy if exists ea_banner_keeper on public.ea_campaign_banners;
create policy ea_banner_keeper on public.ea_campaign_banners for all to authenticated using(public.ea_is_keeper(id)) with check(public.ea_is_keeper(id));
-- Links are separate, owner-controlled records, not modifications of clue records.
create table if not exists public.ea_evidence_links (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.ea_campaigns(id) on delete cascade,
 clue_a uuid not null references public.ea_items(id) on delete cascade,
 clue_b uuid not null references public.ea_items(id) on delete cascade,
 author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 secret boolean not null default false, created_at timestamptz not null default now(),
 check(clue_a<clue_b), unique(campaign_id,clue_a,clue_b,author_id)
);
create index if not exists ea_links_campaign on public.ea_evidence_links(campaign_id);
create or replace function public.ea_link_endpoint(cid uuid,iid uuid) returns boolean
 language sql stable security definer set search_path='' as $$
 select public.ea_is_member(cid) and exists(select 1 from public.ea_items i where i.id=iid and i.campaign_id=cid and i.kind='clues' and (not i.secret or public.ea_is_keeper(cid)))
$$;
revoke all on function public.ea_link_endpoint(uuid,uuid) from public,anon,authenticated;
grant execute on function public.ea_link_endpoint(uuid,uuid) to authenticated;
alter table public.ea_evidence_links enable row level security;
revoke all on public.ea_evidence_links from public,anon,authenticated;
grant select,insert,delete on public.ea_evidence_links to authenticated;
drop policy if exists ea_link_read on public.ea_evidence_links;
create policy ea_link_read on public.ea_evidence_links for select to authenticated using(public.ea_is_member(campaign_id) and (not secret or public.ea_is_keeper(campaign_id)) and public.ea_link_endpoint(campaign_id,clue_a) and public.ea_link_endpoint(campaign_id,clue_b));
drop policy if exists ea_link_insert on public.ea_evidence_links;
create policy ea_link_insert on public.ea_evidence_links for insert to authenticated with check(author_id=auth.uid() and public.ea_is_member(campaign_id) and (not secret or public.ea_is_keeper(campaign_id)) and public.ea_link_endpoint(campaign_id,clue_a) and public.ea_link_endpoint(campaign_id,clue_b));
drop policy if exists ea_link_delete on public.ea_evidence_links;
create policy ea_link_delete on public.ea_evidence_links for delete to authenticated using(author_id=auth.uid() and public.ea_is_member(campaign_id));
-- Existing links predate attribution; keep them unchanged as neutral legacy links.
-- Signal authorized clients using the site's existing private realtime channel.
create or replace function public.ea_library_signal() returns trigger language plpgsql security definer set search_path='' as $$
declare cid uuid; private_only boolean;
begin
 if TG_TABLE_NAME='ea_campaign_banners' then
   if TG_OP='DELETE' then cid=old.id; else cid=new.id; end if;
   private_only=false;
 else
   if TG_OP='DELETE' then cid=old.campaign_id; private_only=old.secret; else cid=new.campaign_id; private_only=new.secret; end if;
 end if;
 perform public.ea_signal(cid,private_only);
 if TG_OP='DELETE' then return old; else return new; end if;
end;$$;
revoke all on function public.ea_library_signal() from public,anon,authenticated;
drop trigger if exists ea_library_banner_signal on public.ea_campaign_banners;
create trigger ea_library_banner_signal after insert or update or delete on public.ea_campaign_banners for each row execute function public.ea_library_signal();
drop trigger if exists ea_library_link_signal on public.ea_evidence_links;
create trigger ea_library_link_signal after insert or delete on public.ea_evidence_links for each row execute function public.ea_library_signal();
commit;
