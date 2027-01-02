// Keep one short-lived pointer per destination in this tab. Never cache
// evidence, questions or permissions. The receiving page checks membership.
const lifetime = 30 * 60 * 1000;
const topics = "contextlattice.topicSelection.v1";
const consoleKey = "contextlattice.consoleSelection.v1";

function destination(route: string, key: string, project: string) {
  if (!project) return route;
  try {
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify({ id, project, expires: Date.now() + lifetime }));
    return route + "#selection=" + id;
  } catch {
    return route + "#selection=unavailable";
  }
}

function selection(key: string): string | null {
  if (!location.hash.startsWith("#selection=")) return "";
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || "null");
    if (stored && typeof stored.project === "string" && stored.project &&
        typeof stored.id === "string" && stored.id && Number.isFinite(stored.expires) &&
        stored.expires > Date.now() && location.hash === "#selection=" + stored.id) {
      return stored.project;
    }
  } catch {
    // Storage can be disabled. Never guess the user's project.
  }
  return null;
}

export function topicDestination(project: string) {
  return destination("/mindmap", topics, project);
}

export function readTopicSelection() {
  return selection(topics);
}

export function consoleDestination(project: string) {
  return destination("/console", consoleKey, project);
}

export function readConsoleSelection() {
  const project = selection(consoleKey);
  return project && /^(all|__all__)$/i.test(project.trim()) ? null : project;
}
