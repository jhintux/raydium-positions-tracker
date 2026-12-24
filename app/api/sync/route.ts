import { refuseStranger } from "@/lib/session";
import { syncYear } from "@/lib/sync";
import { limaParts } from "@/lib/time";

export const maxDuration = 300;

export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { year?: number } | null;
  const year = Number(body?.year ?? limaParts(new Date()).year);
  if (!Number.isInteger(year)) return Response.json({ error: "Choose a calendar year." }, { status: 400 });
  try {
    const result = await syncYear(year);
    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sync failed";
    const frame = error instanceof Error
      ? error.stack?.split("\n").map((line) => line.trim()).find((line) => (line.includes("lib/") || line.includes("app/")) && !line.includes(".next/"))
      : undefined;
    console.error(`[sync] failed: ${frame ? `${message} @ ${frame.replace(/^at\s+/, "")}` : message}`);
    return Response.json({ error: frame ? `${message} @ ${frame.replace(/^at\s+/, "")}` : message }, { status: 400 });
  }
}
