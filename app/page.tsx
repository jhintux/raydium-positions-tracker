import { connection } from "next/server";
import { Suspense } from "react";
import { Replace } from "@/components/replace";
import { getSettings } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { limaParts } from "@/lib/time";

export const instant = false;

export default function Home() {
  return (
    <Suspense fallback={<p className="text-muted">Opening the current month…</p>}>
      <Gate />
    </Suspense>
  );
}

async function Gate() {
  await connection();
  await requireSession();
  const settings = await getSettings();
  if (!settings.wallet) return <Replace href="/settings" />;
  const today = limaParts(new Date());
  return <Replace href={`/${today.year}/${today.month}`} />;
}
