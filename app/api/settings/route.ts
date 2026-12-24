import { getSettings, saveSettings } from "@/lib/db";
import { refuseStranger } from "@/lib/session";
import { isWalletAddress } from "@/lib/wallets";

export async function GET() {
  const refused = await refuseStranger();
  if (refused) return refused;
  const settings = await getSettings();
  return Response.json({ wallet: settings.wallet });
}

export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { wallet?: string } | null;
  const wallet = body?.wallet?.trim() ?? "";
  if (!isWalletAddress(wallet)) return Response.json({ error: "Enter a Solana wallet address." }, { status: 400 });
  const current = await getSettings();
  const walletChanged = current.wallet.length > 0 && current.wallet !== wallet;
  await saveSettings(wallet, walletChanged);
  return Response.json({ ok: true, cleared: walletChanged });
}
