"use client";

import { useState } from "react";

export function SignOutButton() {
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setFailed(false);
    const response = await fetch("/api/logout", { method: "POST" }).catch(() => null);
    // 401 means the session had already ended.
    if (response?.ok || response?.status === 401) {
      // A full load drops the ledger pages the browser still holds.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    } else {
      setFailed(true);
    }
  }

  return (
    <button type="button" onClick={signOut} className="cursor-pointer underline decoration-line underline-offset-4">
      {failed ? "Could not sign out. Try again" : "Sign out"}
    </button>
  );
}
