import { BACKEND_URL } from "./config.js";

// How long a stored listing (cached or saved) is trusted before it's checked
// against RescueGroups again. A trade-off between how long a removed listing
// can linger and how many API calls the checks cost.
export const AVAILABILITY_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const VALIDATE_BATCH_SIZE = 100; // the server's per-request id cap

// Returns the Set of `ids` that are still available listings. Throws on any
// failed or malformed response, so a caller never mistakes an error for
// "nothing is available".
export async function fetchAvailableIds(ids, signal) {
  const backendUrl = BACKEND_URL.replace(/\/$/, "");
  const available = new Set();
  for (let i = 0; i < ids.length; i += VALIDATE_BATCH_SIZE) {
    const response = await fetch(`${backendUrl}/api/validate-cats`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids.slice(i, i + VALIDATE_BATCH_SIZE) }),
      signal
    });
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => ({}))).error || "Could not validate cats."
      );
    const { availableIds } = await response.json();
    if (!Array.isArray(availableIds)) throw new Error("Malformed validation response.");
    availableIds.forEach((id) => available.add(String(id)));
  }
  return available;
}
