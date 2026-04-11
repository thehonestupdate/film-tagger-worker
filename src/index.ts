type TraitLevel = 1 | 2 | 3;

type AddTagsPayload = {
  player?: {
    name?: string;
    school?: string;
    yearClass?: string;
    position?: string;
  };
  notes?: string;
  outputText?: string;
  traits?: {
    traitName?: string;
    traitLevel?: number;
  }[];
};

type EvaluationRow = {
  id: number;
  player_name: string;
  school: string;
  year_class: string;
  position: string | null;
  notes: string;
  output_text: string;
  created_at: string;
  traits: string | null;
};

type Env = {
  DB: D1Database;
};

const jsonHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const clean = (value: unknown) => String(value ?? "").trim();
const isTraitLevel = (value: number): value is TraitLevel => value === 1 || value === 2 || value === 3;

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { ...jsonHeaders, ...(init.headers || {}) },
  });

function parseTraits(raw: AddTagsPayload["traits"]) {
  if (!Array.isArray(raw)) return [];

  return raw
    .map((trait) => {
      const traitName = clean(trait?.traitName);
      const traitLevel = Number(trait?.traitLevel);
      return traitName && isTraitLevel(traitLevel) ? { traitName, traitLevel } : null;
    })
    .filter((trait): trait is { traitName: string; traitLevel: TraitLevel } => Boolean(trait));
}

async function addTags(req: Request, env: Env) {
  const body = (await req.json().catch(() => ({}))) as AddTagsPayload;
  const player = body.player || {};
  const playerName = clean(player.name);
  const school = clean(player.school);
  const yearClass = clean(player.yearClass);
  const position = clean(player.position);
  const notes = clean(body.notes);
  const outputText = clean(body.outputText);
  const traits = parseTraits(body.traits);

  if (!playerName || !school || !yearClass) {
    return json({ error: "Missing player name, school, or year/class" }, { status: 400 });
  }

  if (!notes) {
    return json({ error: "Missing notes" }, { status: 400 });
  }

  if (!outputText) {
    return json({ error: "Missing output text" }, { status: 400 });
  }

  if (!traits.length) {
    return json({ error: "Missing selected traits" }, { status: 400 });
  }

  const row = await env.DB.prepare(
    `INSERT INTO evaluations (player_name, school, year_class, position, notes, output_text)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING id`
  )
    .bind(playerName, school, yearClass, position || null, notes, outputText)
    .first<{ id: number }>();

  if (!row?.id) {
    return json({ error: "Failed to save evaluation" }, { status: 500 });
  }

  await env.DB.batch(
    traits.map((trait) =>
      env.DB.prepare(
        `INSERT INTO evaluation_traits (evaluation_id, trait_name, trait_level)
         VALUES (?, ?, ?)`
      ).bind(row.id, trait.traitName, trait.traitLevel)
    )
  );

  return json({ ok: true, id: row.id });
}

function addLikeFilter(conditions: string[], params: unknown[], field: string, value: string) {
  const trimmed = value.trim();
  if (!trimmed) return;
  conditions.push(`LOWER(${field}) LIKE ?`);
  params.push(`%${trimmed.toLowerCase()}%`);
}

function parseTraitBlob(blob: string | null) {
  if (!blob) return [];

  return blob
    .split("||")
    .map((part) => {
      const [traitName, level] = part.split("::");
      const traitLevel = Number(level);
      return traitName && isTraitLevel(traitLevel) ? { traitName, traitLevel } : null;
    })
    .filter((trait): trait is { traitName: string; traitLevel: TraitLevel } => Boolean(trait));
}

async function listEvaluations(req: Request, env: Env) {
  const url = new URL(req.url);
  const search = clean(url.searchParams.get("search"));
  const school = clean(url.searchParams.get("school"));
  const yearClass = clean(url.searchParams.get("yearClass"));
  const position = clean(url.searchParams.get("position"));
  const trait = clean(url.searchParams.get("trait"));
  const level = Number(url.searchParams.get("level") || 0);
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (search) {
    conditions.push(`LOWER(e.player_name || ' ' || e.school || ' ' || e.year_class || ' ' || COALESCE(e.position, '') || ' ' || e.notes || ' ' || e.output_text) LIKE ?`);
    params.push(`%${search.toLowerCase()}%`);
  }

  addLikeFilter(conditions, params, "e.school", school);
  addLikeFilter(conditions, params, "e.year_class", yearClass);

  if (position) {
    conditions.push(`e.position = ?`);
    params.push(position);
  }

  if (trait && isTraitLevel(level)) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM evaluation_traits ft
        WHERE ft.evaluation_id = e.id
          AND LOWER(ft.trait_name) LIKE ?
          AND ft.trait_level = ?
      )`
    );
    params.push(`%${trait.toLowerCase()}%`, level);
  } else if (trait) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM evaluation_traits ft
        WHERE ft.evaluation_id = e.id
          AND LOWER(ft.trait_name) LIKE ?
      )`
    );
    params.push(`%${trait.toLowerCase()}%`);
  } else if (isTraitLevel(level)) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM evaluation_traits ft
        WHERE ft.evaluation_id = e.id
          AND ft.trait_level = ?
      )`
    );
    params.push(level);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await env.DB.prepare(
    `SELECT
       e.id,
       e.player_name,
       e.school,
       e.year_class,
       e.position,
       e.notes,
       e.output_text,
       e.created_at,
       GROUP_CONCAT(t.trait_name || '::' || t.trait_level, '||') AS traits
     FROM evaluations e
     LEFT JOIN evaluation_traits t ON t.evaluation_id = e.id
     ${where}
     GROUP BY e.id
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT 100`
  )
    .bind(...params)
    .all<EvaluationRow>();

  const evaluations = result.results.map((row) => ({
    id: row.id,
    playerName: row.player_name,
    school: row.school,
    yearClass: row.year_class,
    position: row.position || "",
    notes: row.notes,
    outputText: row.output_text,
    createdAt: row.created_at,
    traits: parseTraitBlob(row.traits),
  }));

  return json({ evaluations });
}

async function deleteEvaluation(id: number, env: Env) {
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Invalid evaluation id" }, { status: 400 });
  }

  const existing = await env.DB.prepare("SELECT id FROM evaluations WHERE id = ?").bind(id).first<{ id: number }>();
  if (!existing) {
    return json({ error: "Evaluation not found" }, { status: 404 });
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM evaluation_traits WHERE evaluation_id = ?").bind(id),
    env.DB.prepare("DELETE FROM evaluations WHERE id = ?").bind(id),
  ]);

  return json({ ok: true, id });
}

export default {
  async fetch(req: Request, env: Env) {
    if (req.method === "OPTIONS") {
      return new Response(null, { headers: jsonHeaders });
    }

    const url = new URL(req.url);

    try {
      if (url.pathname === "/api/add-tags" && req.method === "POST") {
        return await addTags(req, env);
      }

      if (url.pathname === "/api/evaluations" && req.method === "GET") {
        return await listEvaluations(req, env);
      }

      const deleteMatch = url.pathname.match(/^\/api\/evaluations\/(\d+)$/);
      if (deleteMatch && req.method === "DELETE") {
        return await deleteEvaluation(Number(deleteMatch[1]), env);
      }

      return json({ error: "Not found" }, { status: 404 });
    } catch (err: unknown) {
      return json({ error: String(err instanceof Error ? err.message : err) }, { status: 500 });
    }
  },
};
