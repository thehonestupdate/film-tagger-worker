export default {
  async fetch(req: Request, env: { AI: any }) {
    const url = new URL(req.url);

    // CORS (optional but helpful if your frontend isn't on same domain yet)
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (req.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    if (url.pathname === "/api/generate" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { prompt?: string };
      const prompt = String(body.prompt || "").trim();
      if (!prompt) {
        return new Response(JSON.stringify({ error: "Missing prompt" }), {
          status: 400,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        });
      }

      try {
        // Pick a solid default model
        const model = "@cf/meta/llama-3.1-8b-instruct";

        // Workers AI "chat-style" request
        const result = await env.AI.run(model, {
          messages: [
            {
              role: "system",
              content:
                "You write natural football scouting blurbs. No bullets, no headings. Football-smart, not corny. Do not invent stats/offers/measurables. Use the user's notes as the truth.",
            },
            { role: "user", content: prompt },
          ],
        });

        // Different models return slightly different shapes; handle common ones
        const text =
          typeof result === "string"
            ? result
            : String((result?.response ?? result?.result ?? "")).trim();

        if (!text) {
          return new Response(JSON.stringify({ error: "Empty model response" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          });
        }

        return new Response(JSON.stringify({ text }), {
          headers: { "Content-Type": "application/json", ...corsHeaders },
        });
      } catch (err: any) {
        const msg = String(err?.message || err || "Workers AI request failed");
        return new Response(JSON.stringify({ error: msg }), {
          status: 500,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        });
      }
    }

    return new Response("Not found", { status: 404, headers: corsHeaders });
  },
};