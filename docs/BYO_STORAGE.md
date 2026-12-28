# Sync with your own Supabase or Firebase project

Windows and Android apps only. Google Drive stays the normal choice; this is for people who want their own project as the storage.

Questline encrypts everything before it leaves the device. Your project holds blobs it cannot read. It can see your email, your username, random ids, sizes and times.

## Before you start

- Set a password for your profile (Account).
- Open **Settings** and turn on **Developer options** at the bottom. Turning it off later only hides the form; a storage in use keeps syncing. The copy buttons there give the same text as the end of this page.

## Supabase

1. Create a project at supabase.com.
2. Open **SQL Editor**, paste the setup SQL, run it.
3. From **Project Settings → API Keys**, copy the **publishable** key (`sb_publishable_...`). Copy the project URL (`https://<ref>.supabase.co`). Never use a secret or `service_role` key; the app refuses it.
4. In the app choose **Supabase**, enter URL, key and email, press **Email me a code**.
5. The email holds a code or a link. Enter the code, or copy the link **without opening it** and paste it. Press **Sign in and check**.
6. After your account exists, turn off new sign-ups (**Authentication → Sign In / Providers**). If your own later sign-in is then refused, turn them on for that one sign-in.

About the emails:

- The built-in sender allows about 2 emails an hour, and only to members of your Supabase organisation. Use that address, or add your own SMTP server.
- To receive a code instead of a link, add `{{ .Token }}` to the **Magic Link** and **Confirm signup** email templates. New free projects on the built-in sender may not let you edit templates; paste the link then.

## Firebase

1. Create a project at console.firebase.google.com.
2. **Authentication → Sign-in method**: enable **Email/Password**.
3. **Firestore Database**: create the database `(default)`. Open **Rules**, paste the rules, **Publish**.
4. From **Project settings**, copy the Web API key and the project ID (or paste the whole `firebaseConfig` block).
5. In the app choose **Firebase**, enter them with an email and password. Tick **Create a new account** the first time. The password is sent to Google once and never stored.
6. Then you can disable new sign-ups (**Authentication → Settings → User actions**).

## Turning sync on

In the sync section above Developer options press **Finish setup**. For an empty project the app makes your **sync key**: save it, paste it back, sync starts.

## The two keys

| Key | What it does |
| --- | --- |
| Recovery key | Resets your app password on a device and opens encrypted backups. |
| Sync key (`SU-...`) | Opens your online data when you add a device and have no linked one at hand. |

Lose the sync key **and** every linked device, and nobody can open the online data.

## Adding another device

1. Best: on the same Wi-Fi, use **Sync with another device** and scan the code. The new device shows the storage it was given; agree if it is yours, then sign in to the project.
2. Not on the same network: connect the new device to the same project, then enter the 16-character code from **Add a device** on a linked device.
3. No linked device left: enter your sync key.

## If the storage you moved to is lost

Connect the old storage again. The app says the profile moved away from it and offers **Use this storage anyway**, which needs your profile password. The lost storage, and any device still on it, will no longer sync with this one.

## Changing or checking the sync key

**Change sync key** asks for your password and shows a new key once. The old key works until the new one is uploaded and confirmed. Other linked devices need to do nothing. **More → Check my sync key** tests a saved key. **More → My sync key was exposed** also re-encrypts everything; other devices must then connect again.

If you synced with Drive before this version, the app asks once to make a sync key. Until you do, your recovery key still opens the online copy.

## Moving to another storage

Connect the second storage while the first is in use. The app asks **Move to ... (copy my data there)** or **Keep ...**. A move switches only after the new storage holds everything; if it fails, the old one stays in use. Your sync key does not change.

- The old data stays where it was. Delete it there yourself if you want.
- Your other devices stay on the old storage until you connect each to the new one. Updated apps show that the profile moved.

## Deleting your data

You manage the data in your own Supabase or Firebase project completely. Questline has no delete button for it: remove the rows, or the whole project, in Supabase or Firebase yourself. **Delete online data** in Settings is for Google Drive only.

## Problems

| Message mentions | Do this |
| --- | --- |
| paused | Resume the Supabase project in its dashboard. |
| project key, API key | Copy the current key and sign in again. |
| tables, rules | Run the SQL, or publish the rules, again. |
| sync stays off | The rules let others read or write. Run the SQL or publish the rules exactly as below. |
| sign in | The session ended. Sign in again in Developer options. |

## Setup SQL (Supabase)

```sql
-- Questline sync storage. Run once in the Supabase SQL Editor. Safe to run again.
-- Questline encrypts everything before it arrives; these rules keep each account to its own rows.

create table if not exists public.azu_blobs (
  user_id    uuid   not null default auth.uid() references auth.users (id) on delete cascade,
  profile_id text   not null check (profile_id ~ '^[0-9a-f]{32}$'),
  device_id  text   not null check (device_id ~ '^[0-9a-f]{32}$'),
  kind       text   not null check (kind in ('ops', 'snapshot', 'device', 'keyslot', 'invite')),
  seq        bigint not null check (seq >= 0),
  body       text   not null check (length(body) <= 5600000),
  created_at timestamptz not null default now(),
  primary key (user_id, profile_id, device_id, kind, seq)
);

create table if not exists public.azu_profiles (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  profile_id text not null check (profile_id ~ '^[0-9a-f]{32}$'),
  username   text not null check (length(username) between 1 and 64),
  primary key (user_id, profile_id)
);

alter table public.azu_blobs enable row level security;
alter table public.azu_profiles enable row level security;

-- Signed-out requests get nothing. Rows never change: read, add and delete only.
revoke all on public.azu_blobs, public.azu_profiles from anon, authenticated;
grant select, insert, delete on public.azu_blobs, public.azu_profiles to authenticated;

drop policy if exists azu_select on public.azu_blobs;
drop policy if exists azu_insert on public.azu_blobs;
drop policy if exists azu_delete on public.azu_blobs;
create policy azu_select on public.azu_blobs for select to authenticated
  using ((select auth.uid()) = user_id);
create policy azu_insert on public.azu_blobs for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy azu_delete on public.azu_blobs for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists azu_select on public.azu_profiles;
drop policy if exists azu_insert on public.azu_profiles;
drop policy if exists azu_delete on public.azu_profiles;
create policy azu_select on public.azu_profiles for select to authenticated
  using ((select auth.uid()) = user_id);
create policy azu_insert on public.azu_profiles for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy azu_delete on public.azu_profiles for delete to authenticated
  using ((select auth.uid()) = user_id);
```

## Security rules (Firestore)

```
rules_version = '2';
// Questline sync storage. Paste into Firestore Database, Rules, then Publish.
// Questline encrypts everything before it arrives; these rules keep each account to its own data.
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/profiles/{pid} {
      function mine() {
        return request.auth != null && request.auth.uid == uid;
      }

      allow read, delete: if mine();
      allow create: if mine()
        && request.resource.data.keys().hasOnly(['username'])
        && request.resource.data.username is string
        && request.resource.data.username.size() <= 64;

      match /devices/{did} {
        allow read, delete: if mine();
        allow create: if mine() && request.resource.data.keys().size() == 0;

        match /{kind}/{seq} {
          allow read, delete: if mine();
          allow create: if mine()
            && kind in ['ops', 'snapshot', 'device', 'keyslot', 'invite']
            && request.resource.data.keys().hasOnly(['body', 'parts', 'hash'])
            && request.resource.data.body is bytes
            && request.resource.data.body.size() <= 700000;

          match /more/{part} {
            allow read, delete: if mine();
            allow create: if mine()
              && request.resource.data.keys().hasOnly(['body'])
              && request.resource.data.body is bytes
              && request.resource.data.body.size() <= 700000;
          }
        }
      }
    }
  }
}
```
