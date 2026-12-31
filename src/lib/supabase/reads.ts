import type { PostgrestError } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";

// Reads of lists that grow with use.

const PAGE = 1000; // PostgREST's row limit (supabase/config.toml max_rows).
const CHUNK = 100;

type Answer = { data: unknown; error: PostgrestError | null; status: number };

/** Every row of a read, a page at a time. `page` must order by a unique key, so no row is skipped. */
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<Answer>) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error, status } = await page(from, from + PAGE - 1);
    if (error) return { data: null, error, status };
    const got = data as T[];
    rows.push(...got);
    if (got.length < PAGE) return { data: rows, error: null, status };
  }
}

/** The display names of these members, as far as the caller may read them (RLS). */
export async function readDisplayNames(supabase: Awaited<ReturnType<typeof createClient>>, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const names = new Map<string, string>();
  const answers = await Promise.all(
    Array.from({ length: Math.ceil(wanted.length / CHUNK) }, (_, i) =>
      // eslint-disable-next-line no-restricted-syntax -- the one place that splits a list of ids
      supabase.from("profiles").select("id, display_name").in("id", wanted.slice(i * CHUNK, (i + 1) * CHUNK)),
    ),
  );
  for (const { data, error } of answers) {
    if (error) return { data: null, error };
    for (const p of data as { id: string; display_name: string | null }[]) names.set(p.id, p.display_name ?? "");
  }
  return { data: names, error: null };
}
