// Makes the database SQL for another company from the Kerala SQL, so the Kerala
// database never has to change for Dubai.
//
//   node supabase/make-company-sql.mjs dubai                 -> supabase/dubai/schema.sql
//   node supabase/make-company-sql.mjs dubai migration-34-x.sql -> supabase/dubai/migration-34-x.sql
//
// What it changes:
//   - time zone Asia/Kolkata -> the company's zone (day boundaries, "today", timestamps)
//   - pg_cron times (UTC) shifted so every job runs at the same LOCAL time as in Kerala
//   - company wording ("Civilion team", "Civilion Home") and money text (inr_text)
// Run it again after every new Kerala migration; review the output before running it on Dubai.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const COMPANIES = {
  dubai: {
    tz: 'Asia/Dubai',
    utcOffsetMin: 240,                     // UTC+4, no daylight saving
    projectRef: 'cftufactfvocbxxqatbl',    // Dubai Supabase project (Mumbai), for its notify Edge Function
    team: 'CiviLion team',
    app: 'CiviLion Home',
    // AED 1,234,567 (western grouping)
    inrText: `create or replace function public.inr_text(n numeric) returns text
language sql immutable as $$
  select case when n < 0 then '−' else '' end || 'AED ' ||
    regexp_replace(trunc(abs(n))::text, '(\\d)(?=(\\d{3})+$)', '\\1,', 'g');
$$;`,
  },
};

const KERALA_OFFSET = 330;                 // Asia/Kolkata = UTC+5:30
const KERALA_REF = 'uflbaasiqfpafltbgfqf'; // Kerala Supabase project

export function convert(sql, c) {
  let out = sql;
  out = out.replaceAll("'Asia/Kolkata'", `'${c.tz}'`);
  // notifications must go to this company's own Edge Function, never Kerala's
  out = out.replaceAll(`https://${KERALA_REF}.supabase.co`, `https://${c.projectRef}.supabase.co`);

  // cron: same local time -> new UTC time
  const shift = KERALA_OFFSET - c.utcOffsetMin;           // minutes to add to the UTC time
  out = out.replace(/(cron\.schedule\(\s*'[^']+'\s*,\s*')(\d+) (\d+) (\S+) (\S+) (\S+)(')/g,
    (_, pre, m, h, dom, mon, dow, post) => {
      let t = +h * 60 + +m + shift, day = 0;
      if (t >= 1440) { t -= 1440; day = 1; } else if (t < 0) { t += 1440; day = -1; }
      if (day && (dom !== '*' || mon !== '*')) throw new Error(`cron day-of-month job crosses midnight: ${m} ${h} ${dom}`);
      const ndow = !day || dow === '*' ? dow : dow.split(',').map((d) => (+d + day + 7) % 7).join(',');
      return `${pre}${t % 60} ${Math.floor(t / 60)} ${dom} ${mon} ${ndow}${post}`;
    });
  out = out.replace(/(-- \d{1,2}:\d\d [ap]m) IST = \d\d:\d\d UTC/g, (_, t) => `${t} ${c.tz === 'Asia/Dubai' ? 'UAE' : c.tz}`);
  out = out.replace(/-- (Sat |Sun )?(\d{1,2}:\d\d [ap]m) IST/g, (_, d = '', t) => `-- ${d}${t} ${c.tz === 'Asia/Dubai' ? 'UAE' : c.tz}`);

  out = out.replaceAll("'Civilion team'", `'${c.team}'`).replaceAll("'Civilion Home'", `'${c.app}'`);
  out = out.replace(/create or replace function public\.inr_text\(n numeric\)[\s\S]*?\n\$\$;/g, () => c.inrText);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [name, file = 'schema.sql'] = process.argv.slice(2);
  const c = COMPANIES[name];
  if (!c) { console.error(`Unknown company "${name}". Known: ${Object.keys(COMPANIES).join(', ')}`); process.exit(1); }
  const src = readFileSync(join(here, basename(file)), 'utf8');
  const dest = join(here, name, basename(file));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, `-- GENERATED for ${name} from supabase/${basename(file)} by make-company-sql.mjs. Do not edit by hand.\n` + convert(src, c));
  const left = (convert(src, c).match(new RegExp(`Asia/Kolkata|Civilion team|'₹'|${KERALA_REF}`, 'g')) || []).length;
  console.log(`wrote ${dest}${left ? `  (WARNING: ${left} Kerala values left)` : ''}`);
}
