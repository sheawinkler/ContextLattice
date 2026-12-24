// A fragment is only a hint. Resolve it against the fresh project list on arrival.
// Keep one short-lived pointer per tab, never packet contents or authority.
const key = "contextlattice.topicSelection.v1";
const lifetime = 30 * 60 * 1000;

export function topicDestination(project: string) {
  if (!project) return "/mindmap";
  try {
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify({ id, project, expires: Date.now() + lifetime }));
    return "/mindmap#selection=" + id;
  } catch {
    return "/mindmap#selection=unavailable";
  }
}

export function readTopicSelection(): string | null {
  if (!location.hash.startsWith("#selection=")) return "";
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || "null");
    if (stored && typeof stored.project === "string" && stored.project &&
        stored.expires > Date.now() && location.hash === "#selection=" + stored.id) {
      return stored.project;
    }
  } catch {
    // Storage can be disabled. Never guess the user's project.
  }
  return null;
}
