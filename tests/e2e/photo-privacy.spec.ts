import { test, expect } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { E2E_EMAIL, assertE2EAccount } from "./auth";
import { signedInClient } from "./harness-session";

// WHO CAN SEE THE PHOTO FILES (2026-12-22). Until that day a storage policy
// let a visitor with no account list every folder and file of the photo
// bucket with the public key any browser gets from the site, then open them
// all (supabase-migration-photo-listing.sql, known-root-causes.md). These
// tests ask Supabase itself, the way an outsider would: the app's own pages
// never showed the hole.
//
// Not asked here: opening somebody else's photo by its exact address. That
// still works for anyone, signed in or not, because the bucket is public and
// Supabase then skips the policies ("Public buckets do not need an RLS
// check", its getObject route, read 2026-12-30). What is closed is finding
// the addresses. The private bucket closes the rest (PRE-LAUNCH.md, A7).
//
// Read-only. The other person's folder is a random real one, and only how
// many entries came back is ever compared or printed.

assertE2EAccount();

const BUCKET = "clothing-images";
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY!, options);

let ownFolder = "";
let otherFolder = "";

/** How many entries this client is shown. A refusal counts as none. */
async function listed(client: SupabaseClient, folder: string): Promise<number> {
  const { data } = await client.storage.from(BUCKET).list(folder, { limit: 100 });
  return data?.length ?? 0;
}

test.beforeAll(async () => {
  const { data: users, error } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (error) throw error;
  ownFolder = users.users.find((u) => u.email?.toLowerCase() === E2E_EMAIL.toLowerCase())?.id ?? "";
  if (!ownFolder) throw new Error(`no account for ${E2E_EMAIL}`);

  // Another account that has photos, so that "0 files" below means refused
  // and not empty.
  const { data: folders } = await admin.storage.from(BUCKET).list("", { limit: 1000 });
  for (const folder of folders ?? []) {
    if (folder.name === ownFolder) continue;
    const { data: files } = await admin.storage.from(BUCKET).list(folder.name, { limit: 1 });
    if (files?.length) {
      otherFolder = folder.name;
      break;
    }
  }
  if (!otherFolder) throw new Error("no other account has photos: nothing to check against");
});

test("a visitor with no account cannot list the photo bucket", async () => {
  const visitor = createClient(url, publicKey, options);
  expect(await listed(visitor, ""), "folders shown to a visitor").toBe(0);
  expect(await listed(visitor, ownFolder), "files of the test account shown to a visitor").toBe(0);
  expect(await listed(visitor, otherFolder), "files of someone else shown to a visitor").toBe(0);
});

test("a signed-in person sees their own files and nobody else's", async () => {
  const person = await signedInClient(E2E_EMAIL);
  expect(await listed(person, ownFolder), "own files").toBeGreaterThan(0);
  expect(await listed(person, otherFolder), "someone else's files").toBe(0);

  const { data: rootEntries } = await person.storage.from(BUCKET).list("", { limit: 100 });
  expect((rootEntries ?? []).filter((e) => e.name !== ownFolder).length, "other people's folders").toBe(0);

  // Downloading as the signed-in person: what /api/items/analyze and
  // /api/items/normalize do with the caller's own photo.
  const { data: ownFiles } = await person.storage.from(BUCKET).list(ownFolder, { limit: 1 });
  const { data: photo, error } = await person.storage.from(BUCKET).download(`${ownFolder}/${ownFiles![0].name}`);
  expect(error, "own photo opens").toBeNull();
  expect(photo?.size, "own photo has something in it").toBeGreaterThan(0);
});
