const bytes = (text: string) => new TextEncoder().encode(text).length;

// An empty optional path means the whole project. Once the user chooses
// a topic, require its exact spelling so a typo cannot broaden the search.
export function topicIssue(path: unknown): string {
  if (typeof path !== "string" || !path.trim()) return "Enter a topic or use the whole project.";
  if (bytes(path) > 240) return "Shorten the topic to 240 UTF-8 bytes.";
  if (/[\u0000-\u001f\u007f\\\ud800-\udfff]/u.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === ".." || part.trim() !== part)) {
    return "Separate topic names with a single slash. Remove extra spaces and dots at path boundaries.";
  }
  return "";
}

function inTopic(value: unknown, topic: string): boolean {
  return typeof value === "string" && !topicIssue(value) &&
    (value === topic || value.startsWith(topic + "/"));
}

// Never infer membership by parsing a citation or matching words in prose.
// Earlier versions could return parent results with only a top-level label.
export function packetTopicMatches(packet: Record<string, unknown>, project: string, topic: string): boolean {
  if (!topic) return packet.topic_path === undefined || packet.topic_path === "";
  if (topicIssue(topic) || packet.topic_path !== topic || !Array.isArray(packet.evidence)) return false;
  return packet.evidence.every((row) => {
    if (row?.project !== project || !inTopic(row?.topic_path, topic)) return false;
    const { support = [], opposition = [] } = row.proof ?? {};
    return [support, opposition].every((refs) => Array.isArray(refs) && refs.every((ref) =>
      ref && (ref.project === undefined || ref.project === project) &&
      (ref.topic_path === undefined || inTopic(ref.topic_path, topic))));
  });
}

export function projectIssue(project: string): string {
  if (!project.trim() || /^(all|__all__)$/i.test(project.trim())) {
    return "Choose a single project for this question.";
  }
  if (bytes(project.trim()) > 120) return "Shorten the project name to 120 UTF-8 bytes.";
  return "";
}

export function questionIssue(project: string, question: string): string {
  const problem = projectIssue(project);
  if (problem) return problem;
  if (!question.trim()) return "Enter a question.";
  if (bytes(question.trim()) > 1600) return "Shorten the question to 1,600 UTF-8 bytes.";
  return "";
}

export function packetFailure(error: unknown): string {
  switch (error) {
    case "invalid_packet_topic":
      return "Check the topic path. Use up to 240 UTF-8 bytes and separate names with a slash.";
    case "topic_not_confirmed":
      return "The gateway could not confirm the topic for every source. Check the topic or choose the whole project.";
    case "query_shortened":
      return "The entire question did not fit. Shorten it and try again.";
    case "invalid_agent_packet_contract":
      return "The response could not be matched to this project and question.";
    case "project_or_query_too_long":
      return "Use up to 120 UTF-8 bytes for the project and 1,600 for the question.";
    default:
      return "Check your connection and gateway, then try the question again.";
  }
}
