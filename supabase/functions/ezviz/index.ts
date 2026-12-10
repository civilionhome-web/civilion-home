// Supabase Edge Function "ezviz"
// Gives the app a short-lived EZVIZ key so a project's EZVIZ cameras can play inside Civilion Home.
//   POST { project_id }  (with the signed-in user's Authorization header)
//   -> { accessToken, domain }
// Staff get the main key (all cameras). A client gets the key of an EZVIZ sub-account that may only
// view the cameras of that one project. The AppSecret never leaves this function.
//
// Secrets to set in Supabase -> Edge Functions -> Secrets:
//   EZVIZ_APP_KEY, EZVIZ_APP_SECRET   (from the EZVIZ Open Platform application)
// Optional:
//   EZVIZ_AUTH_URL   default https://open.ezvizlife.com  (international token server)
import { createClient } from 'npm:@supabase/supabase-js@2';
import md5 from 'npm:md5@2.3.0';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const APP_KEY = Deno.env.get('EZVIZ_APP_KEY') || '';
const APP_SECRET = Deno.env.get('EZVIZ_APP_SECRET') || '';
const AUTH_URL = Deno.env.get('EZVIZ_AUTH_URL') || 'https://open.ezvizlife.com';
const MARGIN = 6 * 3600 * 1000; // renew keys 6 hours before EZVIZ expires them (they last 7 days)

class EzvizError extends Error {}

async function call(base: string, path: string, params: Record<string, string>) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const out = await res.json().catch(() => ({}));
  if (String(out.code) !== '200') throw new EzvizError(`EZVIZ ${path}: ${out.code} ${out.msg || res.status}`);
  return out.data || {};
}

type State = { key: string; token?: string | null; domain?: string | null; expires_at?: string | null; account_id?: string | null; devices?: string | null };
const fresh = (s?: State | null) => !!(s?.token && s.expires_at && new Date(s.expires_at).getTime() - Date.now() > MARGIN);

// deno-lint-ignore no-explicit-any
async function mainKey(db: any): Promise<{ token: string; domain: string }> {
  const { data: s } = await db.from('ezviz_state').select('*').eq('key', 'main').maybeSingle();
  if (fresh(s)) return { token: s.token, domain: s.domain };
  const d = await call(AUTH_URL, '/api/lapp/token/get', { appKey: APP_KEY, appSecret: APP_SECRET });
  const row = { key: 'main', token: d.accessToken, domain: d.areaDomain || AUTH_URL, expires_at: new Date(Number(d.expireTime)).toISOString(), updated_at: new Date().toISOString() };
  await db.from('ezviz_state').upsert(row);
  return { token: row.token, domain: row.domain };
}

// deno-lint-ignore no-explicit-any
async function projectKey(db: any, main: { token: string; domain: string }, projectId: string, serials: string[]): Promise<string> {
  const key = `project:${projectId}`;
  const { data: s0 } = await db.from('ezviz_state').select('*').eq('key', key).maybeSingle();
  const s: State = s0 || { key };
  const devices = serials.join(',');
  let changed = false;
  if (!s.account_id) {
    // a sub-account just for this project; its password is never used to sign in, so it is random and not kept
    const pwd = crypto.randomUUID();
    const d = await call(main.domain, '/api/lapp/ram/account/create', {
      accessToken: main.token,
      accountName: `civ${projectId.replace(/-/g, '').slice(0, 24)}`,
      password: md5(`${APP_KEY}#${pwd}`).toLowerCase(),
    });
    s.account_id = d.accountId;
    changed = true;
  }
  if (changed || s.devices !== devices) {
    // view-only: live view of exactly this project's cameras
    const policy = { Statement: [{ Permission: 'Get,Real', Resource: serials.map((x) => `dev:${x}`) }] };
    await call(main.domain, '/api/lapp/ram/policy/set', { accessToken: main.token, accountId: s.account_id!, policy: JSON.stringify(policy) });
    s.devices = devices;
    s.token = null; // its old key may allow other cameras: get a new one
  }
  if (!fresh(s)) {
    const d = await call(main.domain, '/api/lapp/ram/token/get', { accessToken: main.token, accountId: s.account_id! });
    s.token = d.accessToken;
    s.expires_at = new Date(Number(d.expireTime)).toISOString();
  }
  await db.from('ezviz_state').upsert({ ...s, domain: main.domain, updated_at: new Date().toISOString() });
  return s.token!;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (!APP_KEY || !APP_SECRET) return json({ error: 'EZVIZ is not set up yet (missing EZVIZ_APP_KEY / EZVIZ_APP_SECRET).' }, 503);
  try {
    const { project_id } = await req.json().catch(() => ({}));
    if (!project_id) return json({ error: 'project_id is required' }, 400);
    const url = Deno.env.get('SUPABASE_URL')!;
    const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
    });
    const { data: u } = await asUser.auth.getUser();
    if (!u?.user) return json({ error: 'Please sign in.' }, 401);
    const { data: canView } = await asUser.rpc('can_view_project', { pid: project_id });
    if (!canView) return json({ error: 'You cannot view this project.' }, 403);
    const { data: isStaff } = await asUser.rpc('is_staff');

    const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const main = await mainKey(db);
    if (isStaff) return json({ accessToken: main.token, domain: main.domain });

    const { data: cams } = await db.from('cameras').select('ezviz_serial')
      .eq('project_id', project_id).eq('stream_type', 'ezviz').eq('active', true);
    const serials = [...new Set((cams || []).map((c: { ezviz_serial: string | null }) => (c.ezviz_serial || '').trim().toUpperCase()).filter(Boolean))].sort();
    if (!serials.length) return json({ error: 'No EZVIZ camera is set up for this site.' }, 404);
    const token = await projectKey(db, main, project_id, serials);
    return json({ accessToken: token, domain: main.domain });
  } catch (e) {
    console.error(e);
    const msg = e instanceof EzvizError ? e.message : 'Could not reach the camera service.';
    return json({ error: msg }, 502);
  }
});
