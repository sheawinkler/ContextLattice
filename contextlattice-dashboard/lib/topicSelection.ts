import { topicIssue } from "./packetQuestion";

// Keep one short-lived pointer per destination in this tab. Never cache
// evidence, questions or permissions. The receiving page checks membership.
const lifetime = 30 * 60 * 1000;
const topics = "contextlattice.topicSelection.v1";
const consoleKey = "contextlattice.consoleSelection.v1";

type Selection = { id: string; project: string; topic: string };

function destination(route: string, key: string, project: string, topic = "") {
  if (!project) return route;
  try {
    if (topic && topicIssue(topic)) return route + "#selection=unavailable";
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify({ id, project, ...(topic ? { topic } : {}), expires: Date.now() + lifetime }));
    return route + "#selection=" + id;
  } catch {
    return route + "#selection=unavailable";
  }
}

function selection(key: string): Selection | "" | null {
  if (!location.hash.startsWith("#selection=")) return "";
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || "null");
    if (stored && typeof stored.project === "string" && stored.project &&
        typeof stored.id === "string" && stored.id && Number.isFinite(stored.expires) &&
        stored.expires > Date.now() && location.hash === "#selection=" + stored.id) {
      if (stored.topic !== undefined && topicIssue(stored.topic)) return null;
      return { id: stored.id, project: stored.project, topic: stored.topic ?? "" };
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
  const item = selection(topics);
  return item ? item.project : item;
}

export function consoleDestination(project: string, path = "") {
  return destination("/console", consoleKey, project, path);
}

export function readConsoleSelection() {
  const item = selection(consoleKey);
  return item && /^(all|__all__)$/i.test(item.project.trim()) ? null : item;
}
